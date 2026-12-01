// Socket termination is asynchronous in Baileys rc14. Always flush the
// existing auth store afterwards, even if closing the socket fails.
export async function finishWaShutdown({socket,flushCredentials,flushVersion}){
    try{
        await socket?.end(undefined);
    }finally{
        try{await flushCredentials();}
        finally{await flushVersion();}
    }
}
